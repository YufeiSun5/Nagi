// [伪代码-1] 校验当前仅供测试的公开方法入参和查询边界。
// 原理：数据是从同一冻结的合成全集编码，所有计算在元语言中执行。
stringMap<var> response, error, data, aggregates, group, item;
stringMap<var>[] statusGroups, areaGroups, resultRows;
string[] records, allowedStatuses, allowedPriorities, allowedFields, suppliedFields, parts;
string[] statusFilter, priorityFilter, areaIds, areaPlants, bounds;
string[] plants, areas, types, issues, inspections, dates, requesters, technicians;
int32[] monthDays, matchOrder, sortRanks, statusCounts, areaCounts, areaDowntime;
int32 page, pageSize, rowIndex, previous, position, fieldIndex, statusIndex, areaIndex;
int32 total, last, first, fromDate, toDate, boundDate, year, month, day, boundIndex, charIndex;
int32 currentRank, rowDate, minutes, idNumber, typeIndex, technicianIndex, plantIndex, detailIndex;
string operation, loadField, plant, area, from, to, keyword, sortBy, direction, recordId;
string selectedStatus, selectedPriority, statusText, priorityText, date, errorCode, errorText;
string rowId, rowPlant, rowArea, rowStatus, rowPriority, candidate, decimalDigits, validStatuses, validPriorities, equipment, title, description;
bool descending, allowed, seen;
@@DICTIONARY@@

allowedStatuses={"NEW","ASSIGNED","IN_PROGRESS","COMPLETED","CANCELLED"};
allowedPriorities={"P1","P2","P3","P4"};
validStatuses=",NEW,ASSIGNED,IN_PROGRESS,COMPLETED,CANCELLED,";
validPriorities=",P1,P2,P3,P4,";
decimalDigits="0123456789";
plant=""; area=""; from=""; to=""; keyword=""; statusText=""; priorityText="";
fromDate=0; toDate=0;allowedFields={"requestid","operation","plant","area","statuses","priorities","from","to","keyword","page","pagesize","sortby","sortdirection","id"};
areaIds={"A01","A02","A03","A04","A05","A06","A07","A08","A09"};
areaPlants={"P01","P01","P01","P02","P02","P02","P03","P03","P03"};
monthDays={31,28,31,30,31,30,31,31,30,31,30,31};
statusCounts={0,0,0,0,0}; areaCounts={0,0,0,0,0,0,0,0,0}; areaDowntime={0,0,0,0,0,0,0,0,0};
records={
@@DATA@@
};
detailIndex=0;
response["requestid"]=""; response["operation"]=""; response["dataset"]="@@DATA_HASH@@";
response["revision"]="@@REVISION@@"; response["ok"]=false;
errorCode=""; loadField="request"; errorText="查询参数无效";
if(!request.containsKey("requestid") || Typeof(request["requestid"])!="string")
{
    errorCode="INVALID_REQUEST";
}
else
{
    response["requestid"]=request["requestid"];
    suppliedFields=request.keys();
    for(fieldIndex=1;fieldIndex<=suppliedFields.size();fieldIndex=fieldIndex+1)
    {
        candidate=suppliedFields[fieldIndex]; allowed=false;
        for(position=1;position<=allowedFields.size();position=position+1)
        {
            if(candidate==allowedFields[position]) { allowed=true; }
        }
        if(!allowed) { errorCode="INVALID_REQUEST"; }
    }
}
if(errorCode=="" && request.containsKey("operation") && Typeof(request["operation"])=="string")
{
    operation=(string)request["operation"];
    if(operation!="query" && operation!="detail") { errorCode="INVALID_REQUEST"; }
}
else
{
    errorCode="INVALID_REQUEST";
}
response["operation"]=operation;

// [伪代码-2] 对详情校验工单编号。查询校验厂区、范围、日期、多选和分页参数。
if(errorCode=="" && operation=="detail")
{
    loadField="id"; errorText="工单编号格式无效";
    if(request.containsKey("id") && Typeof(request["id"])=="string") { recordId=(string)request["id"]; }
    if(recordId.Length!=7 || recordId.substr(1,3)!="WO-")
    {
        errorCode="INVALID_ID";
    }
    else
    {
        for(charIndex=4;charIndex<=7;charIndex=charIndex+1)
        {
            if(decimalDigits.indexOf(recordId.substr(charIndex,1),1)<1) { errorCode="INVALID_ID"; }
        }
    }
    if(errorCode=="")
    {
        idNumber=(int32)recordId.substr(4,4).toInt(10);
        if(idNumber<1 || idNumber>records.size()) { errorCode="NOT_FOUND"; errorText="该工单不存在"; }
        else
        {
            detailIndex=idNumber;
        }
    }
}
if(errorCode=="" && operation=="query")
{
    page=1; pageSize=20; sortBy="createdAt"; direction="desc";
    for(fieldIndex=3;fieldIndex<=allowedFields.size()-1;fieldIndex=fieldIndex+1)
    {
        candidate=allowedFields[fieldIndex];
        if(request.containsKey(candidate))
        {
            if(candidate=="page" || candidate=="pagesize")
            {
                if(Typeof(request[candidate])!="int32")
                {
                    errorCode="INVALID_PAGINATION"; loadField=candidate; errorText="页码和页长必须是整数"; break;
                }
                if(candidate=="page") { page=(int32)request[candidate]; }
                else { pageSize=(int32)request[candidate]; }
            }
            else
            {
                if(Typeof(request[candidate])!="string")
                {
                    errorCode="INVALID_FILTER"; loadField=candidate; errorText="筛选参数类型无效"; break;
                }
                if(candidate=="plant") { plant=(string)request[candidate]; }
                if(candidate=="area") { area=(string)request[candidate]; }
                if(candidate=="statuses") { statusText=(string)request[candidate]; }
                if(candidate=="priorities") { priorityText=(string)request[candidate]; }
                if(candidate=="from") { from=(string)request[candidate]; }
                if(candidate=="to") { to=(string)request[candidate]; }
                if(candidate=="keyword") { keyword=(string)request[candidate]; }
                if(candidate=="sortby") { sortBy=(string)request[candidate]; }
                if(candidate=="sortdirection") { direction=(string)request[candidate]; }
            }
        }
    }
    if(errorCode=="" && (page<1 || page>10000 || pageSize<1 || pageSize>50))
    {
        errorCode="INVALID_PAGINATION"; loadField="pagesize"; errorText="分页超出允许范围";
        if(page<1 || page>10000) { loadField="page"; }
    }
    if(errorCode=="" && (keyword.Length>80 || (plant!="" && plant!="P01" && plant!="P02" && plant!="P03")))
    {
        errorCode="INVALID_FILTER"; loadField="keyword"; errorText="关键词最多 80 字";
        if(keyword.Length<=80) { loadField="plant"; errorText="工厂编号无效"; }
    }
    keyword=keyword.trim(1).trim(2).toLowerCase();
@@FEATURE_BEGIN@@
    if(errorCode=="" && area!="")
    {
        allowed=false;
        for(areaIndex=1;areaIndex<=areaIds.size();areaIndex=areaIndex+1)
        {
            if(area==areaIds[areaIndex] && (plant=="" || plant==areaPlants[areaIndex])) { allowed=true; }
        }
        if(!allowed) { errorCode="INVALID_FILTER"; loadField="area"; errorText="区域与工厂不匹配"; }
    }
    if(errorCode=="" )
    {
        bounds.push(from); bounds.push(to);
        for(boundIndex=1;boundIndex<=2;boundIndex=boundIndex+1)
        {
            date=bounds[boundIndex]; boundDate=0;
            if(date!="")
            {
                allowed=date.Length==10 && date.substr(5,1)=="-" && date.substr(8,1)=="-";
                if(allowed)
                {
                    for(charIndex=1;charIndex<=10;charIndex=charIndex+1)
                    {
                        if(charIndex!=5 && charIndex!=8 && decimalDigits.indexOf(date.substr(charIndex,1),1)<1) { allowed=false; }
                    }
                }
                if(allowed)
                {
                    year=(int32)date.substr(1,4).toInt(10);
                    month=(int32)date.substr(6,2).toInt(10);
                    day=(int32)date.substr(9,2).toInt(10);
                    if(month<1 || month>12 || day<1) { allowed=false; }
                    else
                    {
                        last=monthDays[month];
                        if(month==2 && year%4==0 && (year%100!=0 || year%400==0)) { last=29; }
                        allowed=day<=last;
                    }
                    boundDate=year*10000+month*100+day;
                }
                if(!allowed)
                {
                    errorCode="INVALID_DATE_RANGE"; loadField="from"; errorText="日期必须为有效的 YYYY-MM-DD";
                    if(boundIndex==2) { loadField="to"; }
                    break;
                }
            }
            if(boundIndex==1) { fromDate=boundDate; }
            else { toDate=boundDate; }
        }
        if(errorCode=="" && fromDate>0 && toDate>0 && fromDate>toDate)
        {
            errorCode="INVALID_DATE_RANGE"; loadField="to"; errorText="结束日期早于起始日期";
        }
    }
    if(errorCode=="" )
    {
        if(sortBy!="createdAt" && sortBy!="priority" && sortBy!="downtimeMinutes" && sortBy!="id")
        {
            errorCode="INVALID_SORT"; loadField="sortBy"; errorText="排序字段无效";
        }
        else if(direction!="asc" && direction!="desc")
        {
            errorCode="INVALID_SORT"; loadField="sortDirection"; errorText="排序方向无效";
        }
        if(statusText!="") { statusFilter=statusText.split(",",0); }
        if(priorityText!="") { priorityFilter=priorityText.split(",",0); }
        seen=false;
        for(position=1;position<=statusFilter.size();position=position+1)
        {
            selectedStatus=statusFilter[position];
            allowed=validStatuses.indexOf(","+selectedStatus+",",1)>0;
            for(previous=1;previous<position;previous=previous+1)
            {
                if(statusFilter[previous]==selectedStatus) { allowed=false; }
            }
            if(!allowed) { seen=true; }
        }
        if(errorCode=="" && seen)
        {
            errorCode="INVALID_FILTER"; loadField="statuses"; errorText="状态选项无效或重复";
        }
        seen=false;
        for(position=1;position<=priorityFilter.size();position=position+1)
        {
            selectedPriority=priorityFilter[position];
            allowed=validPriorities.indexOf(","+selectedPriority+",",1)>0;
            for(previous=1;previous<position;previous=previous+1)
            {
                if(priorityFilter[previous]==selectedPriority) { allowed=false; }
            }
            if(!allowed) { seen=true; }
        }
        if(errorCode=="" && seen)
        {
            errorCode="INVALID_FILTER"; loadField="priorities"; errorText="优先级选项无效或重复";
        }
    }
@@FEATURE_END@@
}
if(errorCode!="")
{
    if(loadField=="pagesize") { loadField="pageSize"; }
    error["code"]=errorCode; error["field"]=loadField; error["message"]=errorText;
    response["error"]=new error;
    return ConvertToJsonString(response,true);
}

// [伪代码-3] 扫描冻结数据并在切页前汇总。对匹配行按数值键稳定排序。
@@BASELINE_BEGIN@@
sortBy="createdAt"; direction="desc";
@@BASELINE_END@@
descending=direction=="desc";
for(rowIndex=1;operation=="query" && rowIndex<=records.size();rowIndex=rowIndex+1)
{
    parts=records[rowIndex].split("|",0);
    areaIndex=(int32)parts[1].toInt(10); rowArea=areaIds[areaIndex]; rowPlant=areaPlants[areaIndex];
    statusIndex=(int32)parts[8].toInt(10); rowStatus=allowedStatuses[statusIndex];
    rowPriority="P"+parts[9];
    date=dates[(int32)parts[10].toInt(10)];
    rowDate=(int32)date.substr(1,4).toInt(10)*10000+(int32)date.substr(6,2).toInt(10)*100+(int32)date.substr(9,2).toInt(10);
    minutes=(int32)parts[12].toInt(10);
    allowed=plant=="" || rowPlant==plant;
@@FEATURE_BEGIN@@
    if(allowed)
    {
        allowed=(area=="" || rowArea==area) && (fromDate==0 || rowDate>=fromDate) && (toDate==0 || rowDate<=toDate)
            && (statusText=="" || (","+statusText+",").indexOf(","+rowStatus+",",1)>0)
            && (priorityText=="" || (","+priorityText+",").indexOf(","+rowPriority+",",1)>0);
    }
@@FEATURE_END@@
    if(allowed && keyword!="")
    {
        candidate=StringFromInt(10000+rowIndex,10); rowId="WO-"+candidate.substr(2,4);
        typeIndex=(int32)parts[3].toInt(10); title=types[typeIndex]+issues[(int32)parts[4].toInt(10)];
        allowed=rowId.toLowerCase().indexOf(keyword,1)>0 || title.toLowerCase().indexOf(keyword,1)>0;
@@FEATURE_BEGIN@@
        if(!allowed)
        {
            candidate=StringFromInt(100+(int32)parts[2].toInt(10),10);
            equipment=rowArea+"-"+candidate.substr(2,2)+" "+types[typeIndex];
            description=areas[areaIndex]+" "+equipment+"，"+inspections[(int32)parts[5].toInt(10)]+"。";
            allowed=equipment.toLowerCase().indexOf(keyword,1)>0 || description.toLowerCase().indexOf(keyword,1)>0;
        }
@@FEATURE_END@@
    }
    if(!allowed) { continue; }
    for(statusIndex=1;statusIndex<=allowedStatuses.size();statusIndex=statusIndex+1)
    {
        if(rowStatus==allowedStatuses[statusIndex]) { statusCounts[statusIndex]=statusCounts[statusIndex]+1; }
    }
    for(areaIndex=1;areaIndex<=areaIds.size();areaIndex=areaIndex+1)
    {
        if(rowArea==areaIds[areaIndex])
        {
            areaCounts[areaIndex]=areaCounts[areaIndex]+1;
            areaDowntime[areaIndex]=areaDowntime[areaIndex]+minutes;
        }
    }
    currentRank=rowDate;
@@FEATURE_BEGIN@@
    if(sortBy=="priority") { currentRank=(int32)parts[9].toInt(10); }
    if(sortBy=="downtimeMinutes") { currentRank=minutes; }
    if(sortBy=="id") { currentRank=rowIndex; }
@@FEATURE_END@@
    if(descending) { currentRank=-currentRank; }
    matchOrder.push(rowIndex); sortRanks.push(currentRank);
    for(position=(int32)matchOrder.size();position>1;position=position-1)
    {
        previous=position-1;
        // 原理：数据行按工单编号升序。相同主排序键保留扫描顺序。
        if(sortRanks[previous]<=currentRank) { break; }
        sortRanks[position]=sortRanks[previous]; matchOrder[position]=matchOrder[previous];
        sortRanks[previous]=currentRank; matchOrder[previous]=rowIndex;
    }
}

// [伪代码-4] 提取确切分页并独立返回全集聚合。
total=(int32)matchOrder.size();
if(detailIndex>0)
{
    matchOrder.push(detailIndex); first=1; last=1;
}
else
{
    first=(page-1)*pageSize+1; last=first+pageSize-1;
    if(last>total) { last=total; }
}
for(position=first;position<=last;position=position+1)
{
    rowIndex=matchOrder[position]; parts=records[rowIndex].split("|",0);
    areaIndex=(int32)parts[1].toInt(10); rowArea=areaIds[areaIndex]; rowPlant=areaPlants[areaIndex];
    plantIndex=(int32)rowPlant.substr(2,2).toInt(10); typeIndex=(int32)parts[3].toInt(10);
    candidate=StringFromInt(10000+rowIndex,10); rowId="WO-"+candidate.substr(2,4);
    candidate=StringFromInt(100+(int32)parts[2].toInt(10),10);
    equipment=rowArea+"-"+candidate.substr(2,2)+" "+types[typeIndex];
    item.clear();
    item["id"]=rowId; item["plant"]=rowPlant; item["plantname"]=plants[plantIndex];
    item["area"]=rowArea; item["areaname"]=areas[areaIndex]; item["equipment"]=equipment;
    item["title"]=types[typeIndex]+issues[(int32)parts[4].toInt(10)];
    item["description"]=areas[areaIndex]+" "+equipment+"，"+inspections[(int32)parts[5].toInt(10)]+"。";
    item["requestedby"]=requesters[(int32)parts[6].toInt(10)];
    technicianIndex=(int32)parts[7].toInt(10); item["technician"]="";
    if(technicianIndex>0) { item["technician"]=technicians[technicianIndex]; }
    item["status"]=allowedStatuses[(int32)parts[8].toInt(10)]; item["priority"]="P"+parts[9];
    item["createdat"]=dates[(int32)parts[10].toInt(10)]; item["updatedat"]=dates[(int32)parts[11].toInt(10)];
    item["downtime"]=(int32)parts[12].toInt(10); item["estimated"]=(int32)parts[13].toInt(10);
    if(detailIndex>0)
    {
        response["ok"]=true; response["data"]=new item;
        return ConvertToJsonString(response,true);
    }
    resultRows.push(new item);
}
data["total"]=total; data["page"]=page; data["pagesize"]=pageSize; data["items"]=resultRows;
@@FEATURE_BEGIN@@
{
    for(statusIndex=1;statusIndex<=allowedStatuses.size();statusIndex=statusIndex+1)
    {
        group.clear(); group["status"]=allowedStatuses[statusIndex]; group["count"]=statusCounts[statusIndex];
        statusGroups.push(new group);
    }
    for(areaIndex=1;areaIndex<=areaIds.size();areaIndex=areaIndex+1)
    {
        if(areaCounts[areaIndex]>0)
        {
            group.clear(); group["plant"]=areaPlants[areaIndex]; group["area"]=areaIds[areaIndex];
            group["count"]=areaCounts[areaIndex]; group["downtime"]=areaDowntime[areaIndex];
            areaGroups.push(new group);
        }
    }
    aggregates["bystatus"]=statusGroups; aggregates["byarea"]=areaGroups; data["aggregates"]=new aggregates;
}
@@FEATURE_END@@
response["ok"]=true; response["data"]=new data;
return ConvertToJsonString(response,true);
